import { z } from "zod";
import { hookConsumers, matchingConsumers } from "../consumers";
import { agentId, defaultProviderLabel } from "../domain";
import type { Binding } from "../domain";
import { toolSchemas } from "../tool-contract";
import type { ControlContext } from "./context";

async function agentsRead(context: ControlContext): Promise<unknown> {
  return {
    agents: context.state.metadata.agents,
    defaultAgentId: context.state.metadata.defaultAgentId,
    hookConsumers: matchingConsumers(
      hookConsumers.getSnapshot(),
      context.state.metadata.documentId,
    ),
    identityIsAuthentication: false,
  };
}

async function agentUpdate(
  method: "agent_default" | "agent_disconnect",
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  const parsed = toolSchemas[method].parse(parameters);
  if (
    !context.state.metadata.agents.some((agent) => agent.id === parsed.agentId)
  )
    throw Error("This agent is not connected.");
  const agents =
    method === "agent_disconnect"
      ? context.state.metadata.agents.filter(
          (agent) => agent.id !== parsed.agentId,
        )
      : context.state.metadata.agents;
  context.changed({
    ...context.state.metadata,
    agents,
    defaultAgentId:
      method === "agent_default"
        ? parsed.agentId
        : context.state.metadata.defaultAgentId === parsed.agentId
          ? (agents[0]?.id ?? null)
          : context.state.metadata.defaultAgentId,
  });
  await context.recover();
  return { agents, defaultAgentId: context.state.metadata.defaultAgentId };
}

async function agentConnect(
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  const parsed = toolSchemas.agent_connect.parse(parameters);
  if (parsed.provider === "automation")
    throw Error("The automation provider is reserved for unattached findings.");
  if (parsed.provider === "codex") z.string().uuid().parse(parsed.sessionId);
  const previous = context.state.metadata.agents.find(
    (agent) =>
      agent.provider === parsed.provider && agent.sessionId === parsed.sessionId,
  );
  const label =
    parsed.label ?? previous?.label ?? defaultProviderLabel(parsed.provider);
  const binding: Binding = {
    name:
      parsed.name ??
      previous?.name ??
      `${label} · ${parsed.sessionId.slice(-8)}`,
    role: parsed.role ?? previous?.role,
    sessionUrl:
      parsed.sessionUrl ??
      previous?.sessionUrl ??
      (parsed.provider === "codex"
        ? `codex://threads/${parsed.sessionId}`
        : undefined),
    provider: parsed.provider,
    sessionId: parsed.sessionId,
    label,
    commandPath:
      parsed.provider === "codex"
        ? (parsed.commandPath ?? previous?.commandPath ?? context.state.codexPath)
        : "",
  };
  await context.bind(binding, parsed.documentId);
  return {
    documentId: parsed.documentId,
    agent: context.state.metadata.agents.find(
      (agent) => agent.id === agentId(binding),
    ),
    defaultAgentId: context.state.metadata.defaultAgentId,
    agentAccess: context.agentAccess,
  };
}

export const agentControls = {
  agents_read: agentsRead,
  agent_default: (context: ControlContext, parameters: unknown) =>
    agentUpdate("agent_default", context, parameters),
  agent_disconnect: (context: ControlContext, parameters: unknown) =>
    agentUpdate("agent_disconnect", context, parameters),
  agent_connect: agentConnect,
};
