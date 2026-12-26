import { useSyncExternalStore } from "react";
import { Button, Switch } from "react-aria-components";
import { invoke } from "@tauri-apps/api/core";
import { useDocumentSession, useSessionSelector, sameFields } from "./use-session";
import { PanelModal, PanelBody, PanelEmpty } from "./PanelPopover";
import { agentAttribution } from "./domain";
import { hookConsumers, matchingConsumers } from "./consumers";

export default function AgentConnections({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const session = useDocumentSession();
  const state = useSessionSelector(session, state => ({ metadata: state.metadata, path: state.path, agentAccess: state.metadata.agentAccess ?? (state.preferences.agent_edits ? "edit" : "read") }), sameFields);
  const allConsumers = useSyncExternalStore(hookConsumers.subscribe, hookConsumers.getSnapshot);
  const consumers = matchingConsumers(allConsumers, state.metadata.documentId);
  return (
    <PanelModal open={open} onOpenChange={onOpenChange}
        className="agent-connection-popover"
        title="Agents"
        label="Agent connections"
      >
        <PanelBody className="agent-connection-body">
          {!state.metadata.agents.length && !consumers.length && (
            <PanelEmpty>No agents connected.</PanelEmpty>
          )}
          {state.metadata.agents.map((agent) => (
            <div className="connected-agent" key={agent.id}>
              <div className="agent-name">
                <strong>{agentAttribution(agent)}</strong>
                {state.metadata.defaultAgentId === agent.id && (
                  <span>Default recipient</span>
                )}
              </div>
              <details>
                <summary>Session details</summary>
                <code>{agent.sessionId}</code>
                <span>Self-declared identity</span>
              </details>
              <div className="agent-actions">
                {agent.sessionUrl && (
                  <Button
                    className="text-button"
                    onPress={() =>
                      void invoke("open_reference", {
                        documentPath: state.path,
                        reference: agent.sessionUrl,
                      }).catch((error) => session.fail(error))
                    }
                  >
                    Open session
                  </Button>
                )}
                {state.metadata.defaultAgentId !== agent.id && <Button
                  className="text-button"
                  onPress={() =>
                    void session
                      .control("agent_default", {
                        documentId: state.metadata.documentId,
                        agentId: agent.id,
                      })
                      .catch((error) => session.fail(error))
                  }
                >
                  Make default
                </Button>}
                <Button
                  className="text-button"
                  onPress={() =>
                    void session
                      .control("agent_disconnect", {
                        documentId: state.metadata.documentId,
                        agentId: agent.id,
                      })
                      .catch((error) => session.fail(error))
                  }
                >
                  Disconnect
                </Button>
              </div>
            </div>
          ))}
          {consumers.map((consumer) => (
            <div className="connected-agent" key={`hook:${consumer.name}`}>
              <strong>{consumer.name}</strong>
              <details open={consumer.state === "retrying" || consumer.state === "failed"}>
                <summary>
                  {consumer.state === "retrying"
                    ? `Retrying, attempt ${consumer.attempts}`
                    : consumer.state === "failed"
                      ? "Failed"
                      : consumer.connected
                        ? "Connected"
                        : "Not connected"}
                </summary>
                <code>{consumer.target}</code>
                {consumer.error && <span>{consumer.error}</span>}
                {consumer.deadLetters > 0 && (
                  <span>
                    {`${consumer.deadLetters} dead-lettered event${consumer.deadLetters === 1 ? "" : "s"}`}
                  </span>
                )}
              </details>
            </div>
          ))}
          <Switch
            className="permission"
            isSelected={state.agentAccess === "edit"}
            onChange={(enabled) =>
              session.setAgentAccess(enabled ? "edit" : "read")
            }
          >
            <span className="switch-track">
              <span />
            </span>
            Allow agent edits in this document
          </Switch>
          {state.metadata.agentAccess !== null && (
            <Button
              className="text-button"
              onPress={() =>
                session.setAgentAccess(null)
              }
            >
              Use app default
            </Button>
          )}
        </PanelBody>
    </PanelModal>
  );
}
